import React, {
  useEffect,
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
} from "lucide-react";
import "./styles.css";

type Data = Record<string, any>;
type User = { name: string; email: string; role: string };
const DEMO_USERS: Array<{ email: string; name: string; role: string }> = [
  { email: "candidate@pariksha.local", name: "Demo Candidate", role: "Candidate" },
  { email: "admin@pariksha.local", name: "Ananya Verma", role: "Examination administrator" },
  { email: "result@pariksha.local", name: "Raghav Menon", role: "Result administrator" },
  { email: "finance@pariksha.local", name: "Meera Iyer", role: "Finance officer" },
  { email: "scan@pariksha.local", name: "Vikram Das", role: "Scanning operator" },
  { email: "reviewer@pariksha.local", name: "Sana Qureshi", role: "Answer sheet reviewer" },
  { email: "expert@pariksha.local", name: "Dr. Arjun Rao", role: "Subject expert" },
  { email: "helpdesk@pariksha.local", name: "Priya Nair", role: "Helpline" },
  { email: "dept@pariksha.local", name: "Home Department Cell", role: "Recruiting department · DEP01" },
  { email: "dept-finance@pariksha.local", name: "Finance Department Cell", role: "Recruiting department · DEP02" },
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
const human = (key: string) =>
  key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .replace(/^./, (c) => c.toUpperCase());
async function api(path: string, method = "GET", body?: unknown) {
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
    throw new Error(error?.message || `Request failed (${response.status})`);
  }
  return response.json();
}
function useData(path: string) {
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const refresh = async () => {
    setLoading(true);
    setError("");
    try {
      setData(await api(path));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    setData(null);
    void refresh();
  }, [path]);
  return { data, error, loading, refresh };
}
function Status({ value }: { value: string }) {
  return (
    <span
      className={
        "status " +
        (/READY|PAID|FINAL|CONFIRMED|COMPLETE|PUBLISHED|SUCCESS|DELIVERED|ALLOCATED|ACTIVE/.test(
          value,
        )
          ? "positive"
          : /FAILED|REVOKED|CANCELLED|CORRUPT|REJECTED/.test(value)
            ? "negative"
            : "neutral")
      }
    >
      {human(value)}
    </span>
  );
}
function Value({ value }: { value: any }): ReactNode {
  if (value == null) return <span className="muted">Unavailable</span>;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" && /^[A-Z_]{3,}$/.test(value))
    return <Status value={value} />;
  if (typeof value === "object")
    return (
      <details>
        <summary>
          {Array.isArray(value) ? `${value.length} records` : "View details"}
        </summary>
        <pre>{JSON.stringify(value, null, 2)}</pre>
      </details>
    );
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
                    <Value value={r[k]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div className="record-grid">
      {Object.entries(data).map(([key, v]) =>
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
              <Value value={v} />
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
  const { data, error, loading, refresh } = useData(path);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{title}</h2>
        <button
          className="icon-btn"
          title="Refresh"
          aria-label="Refresh"
          onClick={refresh}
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
                phone: form.get("phone"),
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
          <h1>Your next chapter starts here.</h1>
          <p>
            One secure portal for the application, examination and selection
            process.
          </p>
          <div className="aside-rule" />
          <div className="aside-item">
            <ShieldCheck size={22} /> Secure candidate records
          </div>
          <div className="aside-item">
            <Clock3 size={22} /> Track your examination progress
          </div>
          <div className="aside-item">
            <CheckCircle2 size={22} /> Verified admit cards and results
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
                : "Who is signing in?"}
          </h2>
          <p className="muted">
            {register
              ? "Register to start your examination application."
              : mode === "password"
                ? "For a registered account outside the demo users below."
                : "Pick a user — you go straight to their workspace. No password to type."}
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
                  <input required name="name" autoComplete="name" />
                </label>
                <label>
                  Date of birth
                  <input required name="dob" type="date" />
                </label>
                <label>
                  Mobile number
                  <input name="phone" type="tel" />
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
              <button className="text-btn" onClick={() => { setMode("pick"); setError(""); }}>
                ← Back to user list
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
              {register ? "Back to sign in" : "New candidate? Create an account"}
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
    [busy, setBusy] = useState(false);
  const { data: setup } = useData("/api/exam/public/setup");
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
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setMessage("");
    try {
      if (app.status === "DRAFT") {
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
          waiverCategory: f.get("waiverCategory") || null,
        });
        const ids = [1, 2, 3].map((i) => String(f.get("district" + i)));
        if (new Set(ids).size !== 3)
          throw new Error("Choose three different districts.");
        await api("/api/app/applications/" + app.id + "/preferences", "PUT", {
          preferences: ids.map((id) => ({
            districtId: id,
            districtName: setup?.districts.find((d: Data) => d.id === id)?.name,
          })),
        });
      }
      const photo = f.get("photo");
      if (photo instanceof File && photo.size)
        await api("/api/app/applications/" + app.id + "/photo", "PUT", photo);
      setMessage("Application saved.");
      refresh();
    } catch (e) {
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
            Photograph
            <input name="photo" type="file" accept="image/png,image/jpeg" />
          </label>
        </div>
        <button className="primary" disabled={busy}>
          {busy ? "Saving…" : "Save application"}
        </button>
        {message && <p role="status">{message}</p>}
      </form>
      {app.status === "DRAFT" && (
        <Action
          label="Submit application"
          path={"/api/app/applications/" + app.id + "/submit"}
          refresh={refresh}
        />
      )}
      <h3>Application history</h3>
      <Records data={data.history || []} />
    </>
  );
}
async function download(id: string) {
  const r = await fetch("/api/exam/cards/" + id + "/download", {
    headers: { Authorization: "Bearer " + sessionStorage.getItem("ph-token") },
  });
  if (!r.ok) throw new Error("Card download unavailable");
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = "admit-card.pdf";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
            data.obligations.map(({ obligation: o, payment: p }: Data) => (
              <div className="payment-row" key={o.id + String(p?.id)}>
                <div>
                  <strong>{human(o.purpose)}</strong>
                  <span>₹{Number(o.amountPaise || 0) / 100}</span>
                </div>
                <Status value={o.status} />
                {!["PAID", "WAIVED", "REFUNDED"].includes(o.status) && (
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
                <Records data={data.active} />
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
        <DataPanel path="/api/assess/objections/me" title="Your objections" />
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
                    <ObjectionForm keyVersion={keyVersion} refresh={refresh} />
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
        <h2>Track your recruitment journey</h2>
        <p>
          Review your application, pay the examination fee and access your admit
          card when it is released.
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
function Command({
  title,
  path,
  template = {},
  method = "POST",
}: {
  title: string;
  path: string;
  template?: Data;
  method?: string;
}) {
  const [text, setText] = useState(JSON.stringify(template, null, 2)),
    [url, setUrl] = useState(path),
    [result, setResult] = useState<Data | null>(null),
    [err, setErr] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <section className="panel">
      <h2>{title}</h2>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr("");
          try {
            setResult(await api(url, method, JSON.parse(text)));
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Endpoint
          <input value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label>
          Request fields
          <textarea
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <button disabled={busy} className="primary">
          {busy ? "Submitting…" : "Submit request"}
        </button>
      </form>
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
      {result && <Records data={result} />}
    </section>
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
  HELPDESK: ["Applications"],
  DEPARTMENT: ["Selections"],
};
const panels: Record<string, [string, string][]> = {
  Overview: [["/health", "Service health"]],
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
function Admin({ page }: { page: string }) {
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
          />
        </section>
      )}
      {page === "Admit cards" && (
        <section className="panel">
          <Action label="Issue cards" path="/api/exam/admin/cards/issue" />
          <Action
            label="Retry failed cards"
            path="/api/exam/admin/cards/retry-failed"
          />
        </section>
      )}
      {page === "Reconciliation" && (
        <section className="panel">
          <Action label="Reconcile payments" path="/api/pay/reconcile" />
        </section>
      )}
      {(panels[page] || []).map(([path, title]) => (
        <DataPanel key={path} path={path} title={title} />
      ))}
      {page === "Centres" && (
        <Command
          title="Cancel centre"
          path="/api/exam/admin/centres/:id/cancel"
        />
      )}
      {page === "Attendance" && (
        <Command
          title="Record attendance"
          path="/api/exam/admin/attendance"
          template={{
            centreId: "",
            shiftId: "",
            candidateId: "",
            status: "PRESENT",
          }}
        />
      )}
      {page === "Scanning" && (
        <Command
          title="Simulate a scanning hub upload"
          path="/sim/hub/upload"
          template={{
            hubId: "HUB01",
            batchKey: "batch-01",
            centreId: "",
            shiftId: "",
            sheets: [],
          }}
        />
      )}
      {page === "Review queue" && (
        <Command
          title="Resolve sheet"
          path="/api/assess/admin/sheets/:id/resolve"
          template={{ responses: "" }}
        />
      )}
      {page === "Answer keys" && (
        <>
          <Command
            title="Create answer key"
            path="/api/assess/admin/keys"
            template={{
              shiftId: "",
              notes: "",
              questions: Array.from({ length: 150 }, (_, i) => ({
                questionNo: i + 1,
                acceptedAnswers: ["A"],
                dropped: false,
              })),
            }}
          />
          <Command
            title="Publish answer key"
            path="/api/assess/admin/keys/:id/publish"
            template={{ status: "PROVISIONAL" }}
          />
        </>
      )}
      {page === "Scoring" && (
        <Command
          title="Run scoring"
          path="/api/assess/admin/scoring/run"
          template={{ keyId: "" }}
        />
      )}
      {page === "Review objections" && (
        <Command
          title="Review objection"
          path="/api/assess/admin/objections/:id/review"
          template={{ decision: "UPHELD", resolution: "" }}
        />
      )}
      {page === "Normalisation" && (
        <Command
          title="Recompute normalisation"
          path="/api/result/admin/normalisations/recompute"
          template={{ reason: "Final key" }}
        />
      )}
      {page === "Publication" && (
        <Command
          title="Prepare scheduled result"
          path="/api/result/admin/revisions"
          template={{
            normalisationId: "",
            reason: "Final result",
            publishAt: "",
          }}
        />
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
const icons = [
  LayoutDashboard,
  FileText,
  CreditCard,
  Ticket,
  ListChecks,
  Trophy,
  Bell,
  Users,
];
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
          {pages.map((p, i) => {
            const Icon = icons[i % icons.length];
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
          <span className="portal-tag">
            <ShieldCheck size={15} /> Secure workspace
          </span>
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
            <Candidate page={active} />
          ) : (
            <Admin page={active} />
          )}
        </div>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
