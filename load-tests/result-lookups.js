import http from "k6/http";
import { check } from "k6";
export const options = {
  stages: [
    { duration: "10s", target: 10 },
    { duration: "15s", target: 50 },
    { duration: "10s", target: 0 },
  ],
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<1000"],
  },
};
const base = __ENV.PUBLIC_ORIGIN || "http://localhost:8080";
export function setup() {
  const r = http.post(
    base + "/api/app/auth/login",
    JSON.stringify({
      email: __ENV.LOAD_EMAIL || "cand001@pariksha.local",
      password: "Pariksha@2026",
    }),
    { headers: { "Content-Type": "application/json" } },
  );
  if (r.status !== 200) throw new Error("Seed a candidate first");
  return { token: r.json("token") };
}
export default function (data) {
  const r = http.get(base + "/api/result/me", {
    headers: { Authorization: "Bearer " + data.token },
  });
  check(r, { "result lookup succeeds": (v) => v.status === 200 });
}
