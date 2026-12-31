import fs from "node:fs";

const SEVERITY_RANK = {
  critical: 4,
  high: 3,
  moderate: 2,
  low: 1,
  info: 0,
};

const SEVERITY_BADGE = {
  critical: "CRITICAL",
  high: "HIGH",
  moderate: "MODERATE",
  low: "LOW",
  info: "INFO",
};

function escapeMarkdownCell(text) {
  return String(text ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

function parseAuditJson(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("Audit report file is empty (pnpm audit may have failed before producing JSON)");
  }
  const parsed = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Audit report is not a valid JSON object");
  }
  if (parsed.error) {
    throw new Error(`pnpm audit returned error: ${JSON.stringify(parsed.error)}`);
  }
  return parsed;
}

function main() {
  const inputPath = process.argv[2];
  const minLevel = (process.argv[3] || "moderate").toLowerCase();
  const minRank = SEVERITY_RANK[minLevel] ?? SEVERITY_RANK.moderate;

  if (!inputPath) {
    console.error("Usage: node scripts/format-security-audit.mjs <audit.json> [minLevel]");
    process.exit(1);
  }

  const rawText = fs.readFileSync(inputPath, "utf8");
  const report = parseAuditJson(rawText);
  const advisoriesMap = report.advisories && typeof report.advisories === "object"
    ? report.advisories
    : {};

  const items = Object.values(advisoriesMap)
    .filter((adv) => {
      const sev = String(adv.severity || "info").toLowerCase();
      return (SEVERITY_RANK[sev] ?? 0) >= minRank;
    })
    .sort((a, b) => {
      const diff =
        (SEVERITY_RANK[String(b.severity || "info").toLowerCase()] ?? 0) -
        (SEVERITY_RANK[String(a.severity || "info").toLowerCase()] ?? 0);
      if (diff !== 0) return diff;
      return String(a.module_name || "").localeCompare(String(b.module_name || ""));
    });

  const counts = { critical: 0, high: 0, moderate: 0, low: 0, info: 0 };
  for (const adv of items) {
    const sev = String(adv.severity || "info").toLowerCase();
    if (sev in counts) counts[sev]++;
  }

  const fingerprint = items
    .map((adv) => `${adv.id}:${adv.module_name}:${adv.severity}:${adv.patched_versions || ""}`)
    .sort()
    .join("|");

  const summaryParts = [];
  if (counts.critical > 0) summaryParts.push(`Critical: ${counts.critical}`);
  if (counts.high > 0) summaryParts.push(`High: ${counts.high}`);
  if (counts.moderate > 0) summaryParts.push(`Moderate: ${counts.moderate}`);
  if (counts.low > 0) summaryParts.push(`Low: ${counts.low}`);

  const title =
    items.length > 0
      ? `[Security] 依存パッケージに ${items.length} 件の脆弱性を検出 (${summaryParts.join(", ")})`
      : "";

  const rows = items.map((adv) => {
    const sev = String(adv.severity || "info").toLowerCase();
    const badge = SEVERITY_BADGE[sev] || sev.toUpperCase();
    const findings = Array.isArray(adv.findings) ? adv.findings : [];
    const versions = [...new Set(findings.map((f) => f.version).filter(Boolean))].join(", ") || "-";
    const paths = [
      ...new Set(
        findings
          .flatMap((f) => (Array.isArray(f.paths) ? f.paths : []))
          .map((p) => p.replace(/^\.>/, "")),
      ),
    ];
    const pathPreview =
      paths.length > 2
        ? `${paths.slice(0, 2).join(", ")} (+${paths.length - 2})`
        : paths.join(", ") || "-";
    const advisoryLink = adv.url
      ? `[${escapeMarkdownCell(adv.title || `GHSA #${adv.id}`)}](${adv.url})`
      : escapeMarkdownCell(adv.title || `Advisory #${adv.id}`);
    const cveText =
      Array.isArray(adv.cves) && adv.cves.length > 0 ? `(${adv.cves.join(", ")})` : "";

    return `| **${badge}** | \`${escapeMarkdownCell(adv.module_name)}\` | \`${escapeMarkdownCell(versions)}\` | \`${escapeMarkdownCell(adv.patched_versions || "未定")}\` | ${advisoryLink}${cveText ? ` ${escapeMarkdownCell(cveText)}` : ""} | \`${escapeMarkdownCell(pathPreview)}\` |`;
  });

  const checkedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const runUrl =
    process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : "";

  const bodyLines = [
    "<!-- solilu-security-audit -->",
    `<!-- audit-fingerprint: ${fingerprint} -->`,
    "",
    `本番依存パッケージ（\`pnpm audit --prod --audit-level=${minLevel}\`）の定期監査で **${items.length} 件** の脆弱性が検出されました。`,
    "",
    "| 深刻度 | パッケージ | 現在の版 | 修正版 | 概要 | 依存経路 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "### 対応メモ",
    "- 更新前に `pnpm run check:licenses`（AGPL/GPL 等の禁止ライセンス混入防止）・`pnpm run typecheck`・`pnpm run build`・`pnpm run test` の通過を確認してください。",
    "- 詳細な非公開アラートと自動修正 PR は GitHub の Dependabot alerts / security updates もあわせて確認してください。",
    "",
    runUrl
      ? `_最終確認: ${checkedAt}（[実行ログ](${runUrl})）_`
      : `_最終確認: ${checkedAt}_`,
  ];

  const output = {
    count: items.length,
    counts,
    fingerprint,
    title,
    body: bodyLines.join("\n"),
  };

  process.stdout.write(JSON.stringify(output, null, 2));
}

main();
