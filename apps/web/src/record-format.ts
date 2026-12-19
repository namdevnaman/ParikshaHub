const TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/;

export function formatTimestamp(value: string): string | null {
  if (!TIMESTAMP_RE.test(value)) return null;

  // PostgreSQL text queries can return a space separator and an hour-only
  // offset (such as +00), neither of which is portable ISO 8601.
  const iso = value
    .replace(" ", "T")
    .replace(
      /\.(\d+)/,
      (_, fraction: string) => "." + fraction.padEnd(3, "0").slice(0, 3),
    )
    .replace(/([+-]\d{2})$/, "$1:00")
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

export function recordLink(value: string) {
  if (
    !/^https?:\/\//i.test(value) &&
    !/^\/(api|sim|verify)(\/|$)/.test(value)
  ) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(value, "http://localhost");
  } catch {
    return null;
  }

  const cardDownload = url.pathname.match(
    /^\/api\/exam\/cards\/([0-9a-f-]{36})\/download$/i,
  );
  if (cardDownload) {
    return { label: "Download PDF", cardId: cardDownload[1] };
  }
  if (url.pathname.startsWith("/verify/")) {
    return { label: "Verify admit card" };
  }
  if (value.startsWith("/")) {
    return { label: "Open endpoint" };
  }
  return { label: url.host };
}
